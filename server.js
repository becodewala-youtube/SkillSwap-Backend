import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { createServer } from 'http';
import { Server } from 'socket.io';
import dotenv from 'dotenv';
import './config/passport.js'; // ⬅️ Adjust the path to wherever your strategy is defined





import connectDB from './config/database.js';
import authRoutes from './routes/auth.js';
import userRoutes from './routes/users.js';
import skillRoutes from './routes/skills.js';
import requestRoutes from './routes/requests.js';
import messageRoutes from './routes/messages.js';
import reviewRoutes from './routes/reviews.js';
import notificationRoutes from './routes/notifications.js';
import uploadRoutes from './routes/upload.js';
import { authenticateSocket } from './middleware/auth.js';

dotenv.config();

const app = express();
const server = createServer(app);
const io = new Server(server, {
  cors: {
    origin: process.env.FRONTEND_URL || "http://localhost:5173",
    methods: ["GET", "POST"]
  }
});

// Connect to MongoDB
connectDB();

// Security middleware
app.use(helmet());
app.use(cors({
  origin: process.env.FRONTEND_URL || "http://localhost:5173",
  credentials: true
}));

// Rate limiting
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 200, // limit each IP to 100 requests per windowMs
  message: 'Too many requests from this IP, please try again later.'
});
app.use('/api/', limiter);

// Body parsing middleware
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// Routes
app.use('/api/auth', authRoutes);
app.use('/api/users', userRoutes);
app.use('/api/skills', skillRoutes);
app.use('/api/requests', requestRoutes);
app.use('/api/messages', messageRoutes);
app.use('/api/reviews', reviewRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/upload', uploadRoutes);

// Health check
app.get('/api/health', (req, res) => {
  res.json({ status: 'OK', message: 'SkillSwap API is running' });
});

// Socket.io connection handling
io.use(authenticateSocket);

// Store active calls
const activeCalls = new Map();

io.on('connection', (socket) => {
  console.log(`User ${socket.userId} connected`);
  
  // Join user to their personal room
  socket.join(`user_${socket.userId}`);
  
  // Handle joining chat rooms
  socket.on('join_chat', (requestId) => {
    socket.join(`chat_${requestId}`);
    console.log(`User ${socket.userId} joined chat ${requestId}`);
  });
  
  // Handle sending messages
  socket.on('send_message', async (data) => {
    try {
      const { requestId, receiverId, content } = data;
      
      // Save message to database
      const Message = (await import('./models/Message.js')).default;
      const newMessage = new Message({
        senderId: socket.userId,
        receiverId,
        requestId,
        content,
        timestamp: new Date()
      });
      
      await newMessage.save();
      await newMessage.populate('senderId', 'name avatar');
      
      // Emit to chat room
      io.to(`chat_${requestId}`).emit('new_message', newMessage);
      
      // Send notification to receiver
      io.to(`user_${receiverId}`).emit('notification', {
        type: 'message',
        message: `New message from ${socket.user.name}`,
        data: { requestId, senderId: socket.userId }
      });
      
    } catch (error) {
      console.error('Error sending message:', error);
      socket.emit('error', { message: 'Failed to send message' });
    }
  });
  
  // Handle typing indicators
  socket.on('typing', (data) => {
    socket.to(`chat_${data.requestId}`).emit('user_typing', {
      userId: socket.userId,
      name: socket.user.name
    });
  });
  
  socket.on('stop_typing', (data) => {
    socket.to(`chat_${data.requestId}`).emit('user_stop_typing', {
      userId: socket.userId
    });
  });
  
  socket.on('disconnect', () => {
    console.log(`User ${socket.userId} disconnected`);
  });
});

// Error handling middleware
app.use((err, req, res, next) => {
  console.error(err.stack);
  res.status(500).json({ 
    message: 'Something went wrong!',
    error: process.env.NODE_ENV === 'development' ? err.message : {}
  });
});

// 404 handler
app.use('*', (req, res) => {
  res.status(404).json({ message: 'Route not found' });
});

const PORT = process.env.PORT || 5000;

server.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});

export { io };