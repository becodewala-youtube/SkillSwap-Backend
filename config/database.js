import mongoose from 'mongoose';

const connectDB = async () => {
  try {
    const conn = await mongoose.connect(process.env.MONGODB_URI);

    console.log(`MongoDB Connected: ${conn.connection.host}`);
    
    // Create indexes for better performance
    await createIndexes();
  } catch (error) {
    console.error('Error connecting to MongoDB:', error.message);
    process.exit(1);
  }
};

const createIndexes = async () => {
  try {
    // User model indexes
    const User = (await import('../models/User.js')).default;
    
    // Check if indexes already exist before creating them
    const userIndexes = await User.collection.getIndexes();
    const hasEmailIndex = Object.keys(userIndexes).some(key => key.includes('email'));
    
    if (!hasEmailIndex) {
      await User.collection.createIndex({ email: 1 }, { unique: true, background: true });
    }
    
    // Skill model indexes
    const Skill = (await import('../models/Skill.js')).default;
    const skillIndexes = await Skill.collection.getIndexes();
    
    // Create text index if it doesn't exist
    const hasTextIndex = Object.keys(skillIndexes).some(key => key.includes('text'));
    if (!hasTextIndex) {
      await Skill.collection.createIndex(
        { title: 'text', description: 'text', tags: 'text' },
        { background: true }
      );
    }
    
    // Create other indexes if they don't exist
    const indexesToCreate = [
      { category: 1 },
      { proficiency: 1 },
      { userId: 1 },
      { 'rating.average': -1 },
      { exchangeCount: -1 },
      { createdAt: -1 }
    ];
    
    for (const indexSpec of indexesToCreate) {
      const indexKey = Object.keys(indexSpec)[0];
      const hasIndex = Object.keys(skillIndexes).some(key => key.includes(indexKey));
      if (!hasIndex) {
        await Skill.collection.createIndex(indexSpec, { background: true });
      }
    }
    
    console.log('Database indexes created successfully');
  } catch (error) {
    console.error('Error creating indexes:', error);
  }
};

export default connectDB;